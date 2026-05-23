using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;
using Brush = System.Windows.Media.Brush;
using Color = System.Windows.Media.Color;
using FontFamily = System.Windows.Media.FontFamily;

namespace Marrow.UI;

internal static partial class ResponseFormatter
{
    private static readonly Brush TextBrush = new SolidColorBrush(Color.FromRgb(0x17, 0x20, 0x33));
    private static readonly Brush MutedBrush = new SolidColorBrush(Color.FromRgb(0x56, 0x65, 0x7A));
    private static readonly Brush CodeBrush = new SolidColorBrush(Color.FromRgb(0x1D, 0x4E, 0xD8));
    private static readonly Brush CodeBackground = new SolidColorBrush(Color.FromRgb(0xEE, 0xF3, 0xFF));
    private static readonly Brush QuoteBorder = new SolidColorBrush(Color.FromRgb(0xFF, 0x8A, 0x3D));

    public static void Render(StackPanel host, string text, bool compact = false)
    {
        host.Children.Clear();

        if (string.IsNullOrWhiteSpace(text)) return;

        var lines = text.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n');
        var paragraph = new List<string>();
        var code = new List<string>();
        var inCode = false;

        void FlushParagraph()
        {
            if (paragraph.Count == 0) return;
            AddParagraph(host, string.Join(" ", paragraph).Trim(), compact);
            paragraph.Clear();
        }

        foreach (var rawLine in lines)
        {
            var line = rawLine.TrimEnd();
            var trimmed = line.Trim();

            if (trimmed.StartsWith("```", StringComparison.Ordinal))
            {
                if (inCode)
                {
                    AddCodeBlock(host, string.Join(Environment.NewLine, code), compact);
                    code.Clear();
                    inCode = false;
                }
                else
                {
                    FlushParagraph();
                    inCode = true;
                }
                continue;
            }

            if (inCode)
            {
                code.Add(line);
                continue;
            }

            if (string.IsNullOrWhiteSpace(trimmed))
            {
                FlushParagraph();
                continue;
            }

            if (trimmed.StartsWith("#", StringComparison.Ordinal))
            {
                FlushParagraph();
                AddHeading(host, trimmed.TrimStart('#').Trim(), compact);
                continue;
            }

            var bulletText = GetBulletText(trimmed);
            if (bulletText is not null)
            {
                FlushParagraph();
                AddBullet(host, bulletText, compact);
                continue;
            }

            var numbered = NumberedLine().Match(trimmed);
            if (numbered.Success)
            {
                FlushParagraph();
                AddBullet(host, numbered.Groups[2].Value.Trim(), compact, numbered.Groups[1].Value + ".");
                continue;
            }

            if (trimmed.StartsWith(">", StringComparison.Ordinal))
            {
                FlushParagraph();
                AddQuote(host, trimmed.TrimStart('>', ' '), compact);
                continue;
            }

            paragraph.Add(trimmed);
        }

        if (inCode && code.Count > 0) AddCodeBlock(host, string.Join(Environment.NewLine, code), compact);
        FlushParagraph();
    }

    private static string? GetBulletText(string trimmed)
    {
        if (trimmed.StartsWith("- ", StringComparison.Ordinal) ||
            trimmed.StartsWith("* ", StringComparison.Ordinal) ||
            trimmed.StartsWith("• ", StringComparison.Ordinal))
            return trimmed[2..].Trim();
        return null;
    }

    private static void AddHeading(StackPanel host, string text, bool compact)
    {
        var block = MakeTextBlock(compact ? 13.5 : 15, compact ? 20 : 23, FontWeights.SemiBold);
        AddInlineRuns(block, text);
        block.Margin = new Thickness(0, host.Children.Count == 0 ? 0 : 8, 0, 5);
        host.Children.Add(block);
    }

    private static void AddParagraph(StackPanel host, string text, bool compact)
    {
        var block = MakeTextBlock(compact ? 13.25 : 14, compact ? 20 : 22, FontWeights.Normal);
        AddInlineRuns(block, text);
        block.Margin = new Thickness(0, host.Children.Count == 0 ? 0 : 5, 0, compact ? 5 : 7);
        host.Children.Add(block);
    }

    private static void AddBullet(StackPanel host, string text, bool compact, string marker = "•")
    {
        var row = new Grid
        {
            Margin = new Thickness(0, host.Children.Count == 0 ? 0 : 3, 0, compact ? 4 : 6),
        };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(compact ? 18 : 22) });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        var mark = new TextBlock
        {
            Text = marker,
            Foreground = MutedBrush,
            FontSize = compact ? 12.5 : 13,
            LineHeight = compact ? 20 : 22,
            FontFamily = new FontFamily("Segoe UI Variable, Segoe UI"),
        };
        Grid.SetColumn(mark, 0);
        row.Children.Add(mark);

        var block = MakeTextBlock(compact ? 13.25 : 14, compact ? 20 : 22, FontWeights.Normal);
        AddInlineRuns(block, text);
        Grid.SetColumn(block, 1);
        row.Children.Add(block);
        host.Children.Add(row);
    }

    private static void AddQuote(StackPanel host, string text, bool compact)
    {
        var border = new Border
        {
            BorderBrush = QuoteBorder,
            BorderThickness = new Thickness(2, 0, 0, 0),
            Padding = new Thickness(10, 0, 0, 0),
            Margin = new Thickness(0, host.Children.Count == 0 ? 0 : 5, 0, compact ? 6 : 8),
        };
        var block = MakeTextBlock(compact ? 13.25 : 14, compact ? 20 : 22, FontWeights.Normal);
        block.Foreground = MutedBrush;
        AddInlineRuns(block, text);
        border.Child = block;
        host.Children.Add(border);
    }

    private static void AddCodeBlock(StackPanel host, string text, bool compact)
    {
        var block = new TextBlock
        {
            Text = text.TrimEnd(),
            Foreground = CodeBrush,
            FontSize = compact ? 12.25 : 12.75,
            LineHeight = compact ? 18 : 20,
            TextWrapping = TextWrapping.Wrap,
            FontFamily = new FontFamily("Cascadia Mono, Consolas"),
        };
        var border = new Border
        {
            Child = block,
            Background = CodeBackground,
            BorderBrush = new SolidColorBrush(Color.FromRgb(0xC9, 0xD7, 0xFF)),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(7),
            Padding = compact ? new Thickness(9, 7, 9, 7) : new Thickness(11, 8, 11, 8),
            Margin = new Thickness(0, host.Children.Count == 0 ? 0 : 5, 0, compact ? 7 : 9),
        };
        host.Children.Add(border);
    }

    private static TextBlock MakeTextBlock(double fontSize, double lineHeight, FontWeight weight)
    {
        return new TextBlock
        {
            Foreground = TextBrush,
            FontSize = fontSize,
            LineHeight = lineHeight,
            FontWeight = weight,
            TextWrapping = TextWrapping.Wrap,
            FontFamily = new FontFamily("Segoe UI Variable, Segoe UI"),
        };
    }

    private static void AddInlineRuns(TextBlock block, string text)
    {
        var pieces = text.Split('`');
        for (var i = 0; i < pieces.Length; i++)
        {
            if (pieces[i].Length == 0) continue;
            var run = new Run(pieces[i]);
            if (i % 2 == 1)
            {
                run.Foreground = CodeBrush;
                run.Background = CodeBackground;
                run.FontFamily = new FontFamily("Cascadia Mono, Consolas");
                run.FontSize = Math.Max(11.5, block.FontSize - 1);
            }
            block.Inlines.Add(run);
        }
    }

    [GeneratedRegex(@"^(\d+)[\.\)]\s+(.+)$")]
    private static partial Regex NumberedLine();
}
